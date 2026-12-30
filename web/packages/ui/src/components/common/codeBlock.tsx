import { CodeBlock as CodePanel, type CodeBlockProps, ContextMenu, ShellBlock } from '@nodaic/ui';
import { Copy } from 'lucide-react';
import { Suspense, createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useCopied } from '../../lib/clipboard';
import { codeLines, lineKeeper } from '../../lib/codeLines';
import { cardHeight } from '../../lib/diagramHeights';
import { fenceTable } from '../../lib/fence-table';
import type { FileTails } from '../../lib/filePaths';
import { fenceClosed } from '../../lib/markdown';
import { type Command } from '../../lib/richMarkdown';
import { magnitude } from '../../lib/table-visual';
import { DataTable, MarkdownTable } from '../DataTable';
import { VisualBoundary } from '../VisualBoundary';
import { Button } from '../ui/button';
import type { ActionItem } from '../ui/actions';
import { ActionItems } from '../ui/actions';
import { lazyAgain } from '../../lib/lazyAgain';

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

const DiagramCard = lazyAgain(() => import('../Diagram').then((m) => ({ default: m.DiagramCard })));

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

/** Beyond this many characters a block stays plain: highlighting runs again on every streamed delta. */
const MAX_HIGHLIGHT = 100_000;

/** While streaming, a block is highlighted again at most this often. */
const STREAM_HIGHLIGHT_MS = 250;

/** `value` while `on` is false; while it is true, `value` as it was at most `ms` ago. */
function useThrottled(value: string, ms: number, on: boolean): string {
  const [held, setHeld] = useState(value);
  const latest = useRef(value);
  useEffect(() => {
    latest.current = value;
  });
  const behind = on && held !== value;
  useEffect(() => {
    if (!behind) return;
    const timer = window.setTimeout(() => setHeld(latest.current), ms);
    return () => window.clearTimeout(timer);
  }, [behind, held, ms]);
  return on ? held : value;
}

/**
 * The code as lines with colors, once the highlighter has loaded and knows the language; plain until then. While the
 * reply streams, only its finished lines are highlighted, at most every STREAM_HIGHLIGHT_MS, and the rest follows as
 * plain text; the whole block is highlighted once the reply ends. A line that did not change keeps its array, so a
 * block that grows draws only its new lines.
 */
function useCode(language: string | undefined, code: string): CodeBlockProps['code'] {
  const h = useHighlighter(!!language);
  const { streaming } = useContext(MdContext);
  const lines = useThrottled(
    streaming ? code.slice(0, code.lastIndexOf('\n') + 1) : code,
    STREAM_HIGHLIGHT_MS,
    streaming,
  );
  const done = code.startsWith(lines) ? lines : '';
  const [keep] = useState(lineKeeper);
  const lit = useMemo(() => {
    const tree = h && language && done && done.length <= MAX_HIGHLIGHT ? h.highlight(language, done) : null;
    return tree && keep(codeLines(tree));
  }, [h, language, done, keep]);
  return useMemo(() => {
    if (!lit) return code;
    const rest = code.slice(done.length);
    // The last of the finished lines is empty: `done` ends with its line break.
    return rest ? [...lit.slice(0, -1), ...rest.split('\n').map((text) => [{ text }])] : lit;
  }, [lit, code, done]);
}

export interface MdSource {
  text: string;
  /** The text is still arriving: a fence that has not closed yet is not a diagram. */
  streaming: boolean;
  /** The text as written (the owner's own message): inline code stays code, never a file or subagent link. */
  plain?: boolean;
  /** The size of the text around: `Markdown` with a `size`. */
  large?: boolean;
}

export const MdContext = createContext<MdSource>({ text: '', streaming: false });

/** The tails that tell apart the files a reply names under one base name (`sameNameTails`); null when none share one. */
export const FileTailsContext = createContext<FileTails | null>(null);

/** In a reply, the subagent its turn spawned that a whole bold (`code` false) or inline code span names, drawn as a link to it; null when it names none. */
export const SubagentLinkContext = createContext<((text: string, code: boolean) => ReactNode) | null>(null);

/** Bold text that is exactly one of the turn's subagents' names opens it. */
export function MdStrong({ children }: Readonly<{ children?: ReactNode }>) {
  const text = textOf(children);
  const link = useContext(SubagentLinkContext);
  return (text !== null && link?.(text, false)) || <strong>{children}</strong>;
}

/** The Task whose transcript is rendering: markdown images and links by file path are served from its directory. */
export const SessionContext = createContext<string | undefined>(undefined);

/** That Task's directory, so a link by absolute path inside it opens and one outside stays text. */
export const WorkdirContext = createContext<string | undefined>(undefined);

/** The folder, in the Task's directory, that relative links and images resolve from: "" for replies, a Markdown file's own folder when it renders. */
export const MdBaseContext = createContext('');

interface Span {
  start: { offset?: number };
  end: { offset?: number };
}

/** A diagram. Until its code is here, its room when it was drawn before, else its source. */
export function MermaidBlock({ source, position }: Readonly<{ source: string; position?: Span }>) {
  const { text, streaming } = useContext(MdContext);
  const ready =
    !streaming || !position || fenceClosed(text, position.start.offset ?? 0, position.end.offset ?? text.length);
  const height = ready ? cardHeight(source) : undefined;
  return (
    <Suspense
      fallback={height ? <div className="my-2.5" style={{ height }} /> : <CodeBlock language="mermaid" code={source} />}
    >
      <DiagramCard source={source} ready={ready} />
    </Suspense>
  );
}

/** A hast `className` (a list or one string) as one string. */
function classText(className: unknown): string {
  if (Array.isArray(className)) return className.join(' ');
  return typeof className === 'string' ? className : '';
}

export const languageOf = (className: unknown): string | undefined =>
  /language-([\w+-]+)/.exec(classText(className))?.[1];

/** The children as one string when they are text (a fenced block's, an inline code's); null when they hold elements. */
export function textOf(children: ReactNode): string | null {
  if (typeof children === 'string') return children;
  return Array.isArray(children) && children.every((c) => typeof c === 'string') ? children.join('') : null;
}

export function MdTable({ children }: Readonly<{ children?: ReactNode }>) {
  const { streaming } = useContext(MdContext);
  return <MarkdownTable streaming={streaming}>{children}</MarkdownTable>;
}

export const SHELL = new Set(['sh', 'bash', 'shell', 'console', 'zsh']);

/** A shell session fence (`commandsOf`): one block, and each command has a button that copies it alone. */
export function CommandRows({ commands }: Readonly<{ commands: Command[] }>) {
  return (
    <ShellBlock
      fit
      copyAll
      translate="no"
      className="my-2.5"
      height="medium"
      entries={commands.map(({ command, output }) => ({ command, output: output.join('\n') }))}
    />
  );
}

/**
 * A csv, tsv or json fence that reads as rows (`fenceTable`) shows as the reply's sortable table, with
 * the fence as written one press away. Any other, and one still streaming, is its code block.
 */
export function DataFence({ language, source }: Readonly<{ language: string; source: string }>) {
  const { streaming } = useContext(MdContext);
  const [raw, setRaw] = useState(false);
  const data = useMemo(() => {
    const table = streaming ? null : fenceTable(language, source);
    if (!table) return null;
    const rows = table.rows.map((values, id) => ({
      id,
      values,
      cells: values.map((value) => (value === null ? '—' : String(value))),
    }));
    // A column of figures is right-aligned, as in a Markdown table.
    const figures = (index: number) => {
      const values = rows.map((row) => row.values[index]).filter((value) => value !== null && value !== '');
      return values.length > 0 && values.every((value) => magnitude(value) !== null);
    };
    return {
      columns: table.columns.map((name, index) => ({ name, align: figures(index) ? ('right' as const) : undefined })),
      rows,
    };
  }, [language, source, streaming]);
  if (!data) return <CodeBlock language={language} code={source} fit />;
  const toggle = (
    <Button size="xs" tone="neutral" onClick={() => setRaw(!raw)}>
      {raw ? 'Show table' : `Show ${language.toUpperCase()}`}
    </Button>
  );
  if (raw) return <CodeBlock language={language} code={source} aside={toggle} fit />;
  return (
    <div className="min-w-0 max-w-full">
      <VisualBoundary fallback={<DataTable {...data} inText />}>
        <DataTable {...data} inText visual />
      </VisualBoundary>
      <div className="-mt-1.5 mb-2.5 flex justify-end">{toggle}</div>
    </div>
  );
}
