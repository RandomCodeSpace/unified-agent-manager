import { Suspense } from 'react';
import { lazyAgain } from '../../lib/lazyAgain';

const KatexMath = lazyAgain(() => import('./markdownKatex'));

/**
 * A LaTeX formula (remark-math: `$$…$$`, `\(…\)`, `\[…\]`, a ```math fence) typeset by KaTeX, which loads on the
 * first one: in the line, or as a block aligned left that scrolls sideways when wider than the pane. Until
 * KaTeX is here, the source as code.
 */
export function MdMath({ tex, display }: Readonly<{ tex: string; display: boolean }>) {
  const Box = display ? 'div' : 'span';
  return (
    <Box className={display ? 'md-math-block' : 'md-math'}>
      <Suspense fallback={<code>{tex}</code>}>
        <KatexMath tex={tex} display={display} />
      </Suspense>
    </Box>
  );
}
