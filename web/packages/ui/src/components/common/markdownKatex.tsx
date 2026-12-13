// Loaded on the first formula (markdownMath.tsx): KaTeX, its fonts and styles stay off startup.
import 'katex/dist/katex.min.css';
// Copying a selection that holds a formula copies its LaTeX source.
import 'katex/contrib/copy-tex';
import { toJsxRuntime } from 'hast-util-to-jsx-runtime';
import { useMemo } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import rehypeKatex from 'rehype-katex';
import { unified } from 'unified';

const katex = unified().use(rehypeKatex).freeze();

/** A formula typeset by KaTeX; one KaTeX cannot read shows its source in KaTeX's error colour. */
export default function KatexMath({ tex, display }: Readonly<{ tex: string; display: boolean }>) {
  return useMemo(() => {
    const code = {
      type: 'element',
      tagName: 'code',
      properties: { className: ['language-math', display ? 'math-display' : 'math-inline'] },
      children: [{ type: 'text', value: tex }],
    };
    const hast = katex.runSync({ type: 'root', children: [code] } as never);
    return toJsxRuntime(hast as never, { Fragment, jsx, jsxs, ignoreInvalidStyle: true });
  }, [tex, display]);
}
