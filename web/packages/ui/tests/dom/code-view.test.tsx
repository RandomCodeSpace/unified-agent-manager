import { render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { CodeView } from '../../src/components/CodeView';

test('a long file previews whole and plain at once, then highlights a slice per frame down to its last line', async () => {
  const lines = 1000;
  const text =
    Array.from({ length: lines }, (_, i) => `export const value${i + 1} = compute("line ${i + 1}");`).join('\n') + '\n';
  const { container } = render(<CodeView path="src/big.ts" text={text} />);
  const shown = () => [...container.querySelectorAll('.nd-code-tokens [data-nd-line], [data-nd-line]')];
  // Every line is in the page from the first render, highlighted or not.
  expect(shown()).toHaveLength(lines);
  expect(shown().at(-1)!.textContent).toContain(`line ${lines}`);
  // The highlighter loads, then the slices light up in turn until the last line has its colours.
  await waitFor(
    () => expect(shown().at(-1)!.querySelector('[data-kind="string"]')?.textContent).toBe(`"line ${lines}"`),
    { timeout: 10_000 },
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
