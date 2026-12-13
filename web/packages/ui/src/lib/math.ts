// LaTeX math in replies (R-073): `remark-math` reads it, the view typesets it (components/common/markdownMath.tsx).

/** `$$…$$` only: a single `$` stays prose, so "costs $5 and $10" is never math. */
export const MATH_OPTIONS = { singleDollarTextMath: false } as const;

// Code is left as written; elsewhere `\(…\)` and `\[…\]` within one paragraph (no blank line inside).
const CODE_OR_TEX =
  /(^ {0,3}(`{3,}|~{3,})[^]*?(?:\n {0,3}\2|(?![^]))|(`+)[^]*?\3)|\\\(((?:(?!\n[ \t]*\n)[^])+?)\\\)|\\\[((?:(?!\n[ \t]*\n)[^])+?)\\\]/gm;

/**
 * LaTeX's own delimiters, `\(…\)` and `\[…\]`, as `$$…$$`: Markdown would read `\(` as an escaped "(" and drop the
 * backslash. Each delimiter keeps its length, so offsets into the text still hold.
 */
export function texDelimiters(text: string): string {
  if (!text.includes('\\(') && !text.includes('\\[')) return text;
  return text.replace(CODE_OR_TEX, (match: string, code: string | undefined) =>
    code ? match : `$$${match.slice(2, -2)}$$`,
  );
}

interface MathNode {
  type: string;
  value?: string;
  position?: unknown;
  data?: unknown;
  children?: MathNode[];
}

/** A paragraph that is one formula alone (`$$x$$`, `\[x\]` on one line) is display math, as a `$$` block is (`mdast-util-math`'s shape). */
export function displayMath(tree: MathNode) {
  tree.children?.forEach((node, i) => {
    const only = node.type === 'paragraph' && node.children?.length === 1 ? node.children[0] : undefined;
    if (only?.type !== 'inlineMath') {
      if (node.type !== 'paragraph') displayMath(node);
      return;
    }
    const value = only.value ?? '';
    const code = {
      type: 'element',
      tagName: 'code',
      properties: { className: ['language-math', 'math-display'] },
      children: [{ type: 'text', value }],
    };
    tree.children![i] = { type: 'math', value, position: node.position, data: { hName: 'pre', hChildren: [code] } };
  });
}
