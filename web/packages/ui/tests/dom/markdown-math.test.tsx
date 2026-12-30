import { render, waitFor } from '@testing-library/react';
import { expect, test } from 'vitest';
import { Markdown } from '../../src/components/common';
import { proseOnly } from '../../src/lib/richMarkdown';

/** The LaTeX source KaTeX keeps in each formula's MathML (what a copy of the formula gives back). */
const sources = (root: Element) =>
  [...root.querySelectorAll('annotation[encoding="application/x-tex"]')].map((a) => a.textContent);

test('display math in $$ and \\[ \\] is typeset as a block; inline \\( \\) and $$ in a line stay in the line', async () => {
  const { container } = render(
    <Markdown
      text={
        'The roots:\n\n$$\nx = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n$$\n\nEuler: \\(e^{i\\pi} + 1 = 0\\), and $$a^2$$ too.\n\n\\[\n\\sum_{k=1}^{n} k\n\\]'
      }
    />,
  );
  await waitFor(() => expect(container.querySelectorAll('.katex')).toHaveLength(4));
  const blocks = [...container.querySelectorAll('[data-math="block"]')];
  expect(blocks.map((b) => sources(b))).toEqual([['x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}'], ['\\sum_{k=1}^{n} k']]);
  expect(blocks.every((b) => b.querySelector('.katex-display'))).toBe(true);
  const inline = [...container.querySelectorAll('p [data-math="inline"]')];
  expect(inline.flatMap((m) => sources(m))).toEqual(['e^{i\\pi} + 1 = 0', 'a^2']);
  expect(container.querySelector('p .katex-display')).toBeNull();
  // No backslash lost, no raw delimiter left.
  expect(container.textContent).not.toMatch(/\$\$|\\\(|\(e\^/);
});

test('a single $ is prose: prices stay text; code keeps its delimiters as written', async () => {
  const { container } = render(
    <Markdown
      text={
        'It costs $5 and $10 a month.\n\nWrite `\\(x\\)` or `$$x$$` for math.\n\n```tex\n\\[ y \\]\n$$z$$\n```\n\nThen \\(n\\).'
      }
    />,
  );
  await waitFor(() => expect(container.querySelector('.katex')).not.toBeNull());
  expect(container.querySelectorAll('[data-math="inline"]')).toHaveLength(1);
  expect(container.querySelector('p')?.textContent).toBe('It costs $5 and $10 a month.');
  expect([...container.querySelectorAll('p code')].map((c) => c.textContent)).toEqual(['\\(x\\)', '$$x$$']);
  expect(container.querySelector('pre')?.textContent).toBe('\\[ y \\]\n$$z$$');
});

test('a reply with display math is more than prose; one with prices is prose', () => {
  expect(proseOnly('$$\nx^2\n$$')).toBe(false);
  expect(proseOnly('\\[ x^2 \\]')).toBe(false);
  expect(proseOnly('It costs $5 and $10.')).toBe(true);
});

test('text shown as typed keeps a math fence as code; a reply typesets it', async () => {
  const fence = 'The fence:\n\n```math\nx+1\n```';
  const own = render(<Markdown text={fence} rich={false} breaks tally={false} />);
  const reply = render(<Markdown text={fence} />);
  await waitFor(() => expect(reply.container.querySelector('.katex')).not.toBeNull());
  expect(sources(reply.container).map((s) => s?.trim())).toEqual(['x+1']);
  expect(own.container.querySelector('.katex, [data-math="inline"], [data-math="block"]')).toBeNull();
  expect(own.container.querySelector('pre')?.textContent).toBe('x+1');
});
