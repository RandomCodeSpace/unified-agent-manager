import { CodeBlock as CodePanel, type CodeBlockProps, ContextMenu } from '@nodaic/ui';
import { Copy } from 'lucide-react';
import { createContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useCopied } from '../../lib/clipboard';
import { codeLines } from '../../lib/codeLines';
import type { ActionItem } from '../ui/actions';
import { ActionItems } from '../ui/actions';

/**
 * A block of code or output: its language or name, the code with colors when `language` is known, and a copy button;
 * right-click offers Copy code.
 */
export function CodeBlock({
  title,
  language,
  code,
  aside,
  height = 'medium',
  fit = false,
}: Readonly<{
  title?: string;
  language?: string;
  code: string;
  aside?: ReactNode;
  /** null when an outer ShowMore sets the height. */
  height?: CodeBlockProps['height'] | null;
  /** As wide as the code, for a block in a reply. */
  fit?: boolean;
}>) {
  // Hide the final line break in the viewer, but copy the source as written.
  const text = code.endsWith('\n') ? code.slice(0, -1) : code;
  const [, copy] = useCopied();
  const items: ActionItem[] = [{ key: 'copy', label: 'Copy code', icon: <Copy />, onSelect: () => copy(code) }];
  const name = title ?? language;
  return (
    <ContextMenu
      trigger={
        <div className="my-2.5">
          <CodePanel
            translate="no"
            // Without a name there is no head line.
            {...(name ? { title: name } : { label: 'Code' })}
            aside={aside}
            code={useCode(language, text)}
            copyText={code}
            copy="hover"
            copyLabel="Copy code"
            height={height ?? undefined}
            wrap="anywhere"
            fit={fit}
          />
        </div>
      }
    >
      <ActionItems items={items} />
    </ContextMenu>
  );
}

type Highlighter = typeof import('../../lib/highlight');
let highlighter: Highlighter | null = null;
let highlighterLoad: Promise<Highlighter> | null = null;

/** The highlighter module once it is here; the first caller that is `on` starts the download. */
export function useHighlighter(on = true): Highlighter | null {
  const [mod, setMod] = useState(highlighter);
  useEffect(() => {
    if (mod || !on) return;
    let live = true;
    // A failed download is forgotten, so the next block to mount tries again.
    highlighterLoad ??= import('../../lib/highlight').then(
      (m) => {
        highlighter = m;
        return m;
      },
      (err: unknown) => {
        highlighterLoad = null;
        throw err;
      },
    );
    highlighterLoad.then(
      (m) => live && setMod(m),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [mod, on]);
  return mod;
}

/** Beyond this many characters a block stays plain. */
const MAX_HIGHLIGHT = 100_000;

/** The code as lines with colors, once the highlighter has loaded and knows the language; plain until then. */
function useCode(language: string | undefined, code: string): CodeBlockProps['code'] {
  const h = useHighlighter(!!language);
  return useMemo(() => {
    const tree = h && language && code.length <= MAX_HIGHLIGHT ? h.highlight(language, code) : null;
    return tree ? codeLines(tree) : code;
  }, [h, language, code]);
}

/** The Task whose transcript is rendering: markdown images and links by file path are served from its directory. */
export const SessionContext = createContext<string | undefined>(undefined);

/** That Task's directory, so a link by absolute path inside it opens and one outside stays text. */
export const WorkdirContext = createContext<string | undefined>(undefined);

/** The folder, in the Task's directory, that relative links and images resolve from: "" for replies, a Markdown file's own folder when it renders. */
export const MdBaseContext = createContext('');
