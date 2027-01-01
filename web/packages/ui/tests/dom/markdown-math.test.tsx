import { render, waitFor } from '@testing-library/react';
import { expect, test } from 'vitest';
import { Markdown, TextRules } from '../../src/components/common';

/** The LaTeX source that KaTeX keeps in each formula (what a copy of the formula gives back). */
const sources = (root: Element) =>
  [...root.querySelectorAll('annotation[encoding="application/x-tex"]')].map((a) => a.textContent?.trim());

test('display math in $$ and \\[ \\] is typeset as a block; inline \\( \\) and $$ in a line stay in the line', async () => {
  const { container } = render(
    <Markdown
      text={
        'The roots:\n\n$$\nx = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n$$\n\nEuler: \\(e^{i\\pi} + 1 = 0\\), and $$a^2$$ too.\n\n\\[\n\\sum_{k=1}^{n} k\n\\]'
      }
    />,
  );
  await waitFor(() => expect(container.querySelectorAll('math')).toHaveLength(4));
  const inLine = [...container.querySelectorAll('p')].filter((p) => p.querySelector('math'));
  expect(inLine.flatMap((p) => sources(p))).toEqual(['e^{i\\pi} + 1 = 0', 'a^2']);
  const blocks = [...container.querySelectorAll('math[display="block"]')];
  expect(blocks.flatMap((b) => sources(b))).toEqual(['x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}', '\\sum_{k=1}^{n} k']);
  expect(blocks.some((b) => b.closest('p'))).toBe(false);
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
  await waitFor(() => expect(container.querySelector('math')).not.toBeNull());
  expect(sources(container)).toEqual(['n']);
  expect(container.querySelector('p')?.textContent).toBe('It costs $5 and $10 a month.');
  expect([...container.querySelectorAll('p code')].map((c) => c.textContent)).toEqual(['\\(x\\)', '$$x$$']);
  expect(container.querySelector('pre')?.textContent?.trim()).toBe('\\[ y \\]\n$$z$$');
});

test('a math fence of a reply is typeset', async () => {
  const { container } = render(
    <TextRules>
      <Markdown text={'The fence:\n\n```math\nx+1\n```'} />
    </TextRules>,
  );
  await waitFor(() => expect(container.querySelector('math')).not.toBeNull());
  expect(sources(container)).toEqual(['x+1']);
});
